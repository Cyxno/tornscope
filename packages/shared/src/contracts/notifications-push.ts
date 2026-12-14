/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* Push notifications                                                          */
/* -------------------------------------------------------------------------- */

export const NotificationsStatusResponseSchema = z.object({
  /** False when the server has no VAPID keys configured. */
  pushConfigured: z.boolean(),
  devices: z.array(
    z.object({
      id: z.string(),
      userAgent: z.string().nullable(),
      /** Coarse human label derived from the user agent ("iPhone · iOS 17.5",
       *  "Mac · Chrome") — never a raw UA string in the UI. Optional for
       *  deploy-order tolerance; clients fall back to a truncated UA. */
      label: z.string().optional(),
      createdAt: z.number(),
      lastSeenAt: z.number(),
      /** True when this row is the browser making the request. */
      current: z.boolean(),
    })
  ),
  preferences: z.object({
    /** Type toggles keyed by canonical NOTIFICATION_TYPES id (legacy keys
     *  normalized server-side). */
    categories: z.record(z.string(), z.boolean()),
    sensitiveDetails: z.boolean(),
    quietStartMin: z.number().nullable(),
    quietEndMin: z.number().nullable(),
    /** Critical alerts may bypass quiet hours. */
    bypassCritical: z.boolean(),
    /** Per-type inline configuration (resolved with shared defaults). */
    typeConfig: z.record(z.string(), z.number()),
    enabledAt: z.number().nullable(),
  }),
});
export type NotificationsStatusResponse = z.infer<typeof NotificationsStatusResponseSchema>;

/** One logical notification event with its per-device delivery outcomes —
 *  the user-visible delivery history (Settings → Notifications). */
export const NotificationHistoryResponseSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      title: z.string(),
      body: z.string(),
      occurredAt: z.number(),
      /** pending | deferred | delivered | failed | suppressed | expired */
      status: z.string(),
      /** Machine reason for a non-delivered outcome (friendly-labeled in UI). */
      reason: z.string().nullable(),
      provenance: z.string(),
      /** Quiet-hours deferral instant (unix sec) — shown as "deferred until …". */
      deliverAtSec: z.number().nullable().optional(),
      /** 2.10.2 event lifecycle instants (NULL on pre-upgrade rows). */
      detectedAtSec: z.number().nullable().optional(),
      scheduledAtSec: z.number().nullable().optional(),
      evaluatedAtSec: z.number().nullable().optional(),
      dispatchedAtSec: z.number().nullable().optional(),
      providerAcceptedAtSec: z.number().nullable().optional(),
      eventSource: z.string().nullable().optional(),
      expiresAtSec: z.number().nullable().optional(),
      /** 2.10.2 (F14 fix): the stable profile-level deduplication identity
       *  and the machine-readable reason an event will never be delivered. */
      dedupeKey: z.string().optional(),
      expiresAtReason: z.string().nullable().optional(),
      deliveries: z.array(
        z.object({
          status: z.string(),
          reason: z.string().nullable(),
          attempts: z.number(),
          sentAt: z.number().nullable(),
          /** 2.10.2 (F14 fix): provider acceptance per device, when recorded. */
          providerAcceptedAtSec: z.number().nullable().optional(),
          /** Coarse device label — NEVER the raw endpoint URL. */
          device: z.string().nullable(),
        })
      ),
    })
  ),
});
export type NotificationHistoryResponse = z.infer<typeof NotificationHistoryResponseSchema>;

