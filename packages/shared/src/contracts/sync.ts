/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { SYNC_OPERATIONAL_STATES, SYNC_OPERATION_REASONS } from "../sync-health.js";
import { DataFreshnessEntrySchema } from "../freshness.js";
import { DataConfidenceMetaSchema } from "./core.js";
import { KeyCapabilitiesSchema, SyncResourceSchema } from "./identity.js";

export const SyncStatusResponseSchema = z.object({
  resources: z.array(
    z.object({
      resource: SyncResourceSchema,
      status: z.string(),
      lastAttemptAt: z.number().nullable(),
      lastSuccessAt: z.number().nullable(),
      nextRunAt: z.number().nullable(),
      recordsCollected: z.number(),
      errorMessage: z.string().nullable(),
    })
  ),
  running: z.boolean(),
});
export type SyncStatusResponse = z.infer<typeof SyncStatusResponseSchema>;

/** Operational sync health per resource — SEPARATE from data confidence.
 * Derived server-side by the shared sync-health module; the frontend only
 * maps codes to copy. */
export const SyncOperationalMetaSchema = z.object({
  state: z.enum(SYNC_OPERATIONAL_STATES),
  reason: z.enum(SYNC_OPERATION_REASONS),
  since: z.number().nullable(),
  overdueBySeconds: z.number().nullable(),
  retryAt: z.number().nullable(),
  recoverable: z.boolean(),
  severity: z.enum(["info", "warning", "error"]),
});
export type SyncOperationalMetaDto = z.infer<typeof SyncOperationalMetaSchema>;
export type SyncOperationReasonDto = SyncOperationalMetaDto["reason"];
export type SyncSeverityDto = SyncOperationalMetaDto["severity"];

export const SyncIncidentSchema = z.object({
  kind: z.enum(["sync_failures", "stale_recovered", "capability_denied"]),
  severity: z.enum(["info", "warning", "error"]),
  reason: z.enum(SYNC_OPERATION_REASONS),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  autoRecovered: z.boolean(),
  failureCount: z.number(),
});
export type SyncIncidentDto = z.infer<typeof SyncIncidentSchema>;

export const SyncRunMetricsSchema = z.object({
  successRate24h: z.number().nullable(),
  failures24h: z.number(),
  // F-03 (additive/optional for older payloads): partially-failed runs.
  partials24h: z.number().optional(),
  avgDurationMs24h: z.number().nullable(),
  recoveries24h: z.number(),
});
export type SyncRunMetricsDto = z.infer<typeof SyncRunMetricsSchema>;

/** Full sync + system health for the Sync Status page. */
export const SyncHealthResponseSchema = z.object({
  running: z.boolean(),
  setupPhase: z.enum(["no_key", "queued", "syncing", "partial", "caught_up", "failed"]),
  /** Requested history window (worker config) coverage is judged against. */
  requestedHistoryDays: z.number(),
  /** 2.0 user-facing per-domain data freshness (worst-of-resources derivation). */
  freshness: z.array(DataFreshnessEntrySchema),
  resources: z.array(
    z.object({
      resource: SyncResourceSchema,
      status: z.string(),
      phase: z.enum(["queued", "running", "backfilling", "caught_up", "partial", "failed", "permission_required"]),
      lastAttemptAt: z.number().nullable(),
      lastSuccessAt: z.number().nullable(),
      nextRunAt: z.number().nullable(),
      lastTimestamp: z.number().nullable(),
      cursor: z.string().nullable(),
      recordsCollected: z.number(),
      errorCount: z.number(),
      errorMessage: z.string().nullable(),
      /**
       * Why the last historical (backward) walk stopped:
       * history_boundary_reached | source_exhausted | max_pages |
       * cursor_stalled | api_error | null (never walked).
       */
      stopReason: z.string().nullable(),
      /** Oldest source timestamp observed during the last backward walk. */
      sourceEarliestAt: z.number().nullable(),
      /** Torn API pages used by the last sync (incremental stays lightweight). */
      lastWalkPages: z.number().nullable(),
      /** Earliest/latest stored structured row for this resource's domain. */
      storedEarliestAt: z.number().nullable(),
      storedLatestAt: z.number().nullable(),
      /** Dataset-level confidence — distinct from the operational phase above. */
      confidence: DataConfidenceMetaSchema,
      /**
       * Operational sync health (is the refresh loop working?) — separate
       * vocabulary from confidence; never merged into one enum.
       */
      operational: SyncOperationalMetaSchema,
      /** Machine reason code of the last failure (null after a success). */
      lastErrorKind: z.string().nullable(),
      /** Recent incident episodes (max 5, derived from SyncRun history). */
      recentIncidents: z.array(SyncIncidentSchema),
      /** Lightweight 24h run metrics (null when the resource never ran). */
      metrics: SyncRunMetricsSchema.nullable(),
      /** Per-category cursor detail (walk resources; empty otherwise). */
      categories: z.array(
        z.object({
          categoryId: z.number(),
          title: z.string().nullable(),
          status: z.string(),
          lastTimestamp: z.number().nullable(),
          lastSuccessAt: z.number().nullable(),
          lastWalkPages: z.number().nullable(),
          lastRecordsInserted: z.number().nullable(),
          errorMessage: z.string().nullable(),
          lastActivityAt: z.number().nullable(),
          frequencySeconds: z.number().nullable(),
          nextRunAt: z.number().nullable(),
        })
      ),
      /** Adaptive schedule summary for the resource. */
      scheduleSummary: z.object({
        total: z.number(),
        due: z.number(),
        hot: z.number(),
        warm: z.number(),
        cold: z.number(),
        veryCold: z.number(),
        retry: z.number(),
        accessDenied: z.number(),
      }),
    })
  ),
  /**
   * 2.10.1 Web Push health, extended in 2.10.2 with event-level lifecycle
   * aggregates. Derived ONLY from the caller's OWN notification rows and
   * persisted schedule — no BullMQ/Redis reads, no infrastructure topology.
   * Provider acceptance is reported as acceptance, NEVER as device display.
   */
  pushHealth: z.object({
    /** Events not yet in a terminal state (pending / deferred / failed). */
    pendingCount: z.number(),
    deferredCount: z.number(),
    failedCount: z.number(),
    /** Machine reason of the most recent failed event (DELIVERY_REASONS). */
    lastError: z.string().nullable(),
    /** Last error category from the per-device ledger, when available. */
    lastDeviceError: z.string().nullable(),
    /** Unix seconds of the most recent successfully delivered push. */
    lastSuccessAt: z.number().nullable(),
    /** Unix seconds of the oldest still-unfinished event (queue age). */
    oldestPendingAt: z.number().nullable(),
    /**
     * 2.10.2 lifecycle aggregates. ALL of them are OPTIONAL for deploy-order
     * tolerance (B4/F4): a 2.10.2 web build may briefly talk to a 2.10.1 API
     * that returns only the original 8 fields. The web MUST guard every one
     * of them with a fallback (it casts responses without a runtime parse).
     * `detectedCount` is the number of events with a recorded detection
     * instant — NOT the total row count (that was the old, misleading value).
     */
    detectedCount: z.number().optional(),
    dispatchedCount: z.number().optional(),
    acceptedCount: z.number().optional(),
    expiredCount: z.number().optional(),
    suppressedCount: z.number().optional(),
    /** Machine-readable failure categories with real counts. */
    failureCategories: z.array(z.object({ reason: z.string(), count: z.number() })).optional(),
    /** Mean of (dispatchedAt - scheduledAt) over ALL recorded events. */
    avgSchedulingDelaySec: z.number().nullable().optional(),
    /** Last provider acceptance instant (NOT device presentation). */
    lastProviderAcceptedAt: z.number().nullable().optional(),
    /** Number of persisted FUTURE travel deadlines currently armed. */
    scheduledDeadlines: z.number().optional(),
    /** Unix seconds of the next due travel deadline, or null. */
    nextDeadlineAt: z.number().nullable().optional(),
    /** Honest capability statement — never a fabricated display receipt. */
    deliveryConfirmation: z.literal("provider-acceptance-only").optional(),
  }),
});
export type SyncHealthResponse = z.infer<typeof SyncHealthResponseSchema>;

export const ApiKeyStatusResponseSchema = z.object({
  hasKey: z.boolean(),
  keyPreview: z.string().nullable(),
  accessLevel: z.string().nullable(),
  accessType: z.string().nullable(),
  validatedAt: z.number().nullable(),
  tornId: z.number().nullable(),
  tornName: z.string().nullable(),
  logAccessAvailable: z.boolean(),
  capabilities: KeyCapabilitiesSchema.nullable(),
});
export type ApiKeyStatusResponse = z.infer<typeof ApiKeyStatusResponseSchema>;

/** Predictable API error envelope. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorSchema>;

