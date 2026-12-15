import { getPrismaClient } from "@tornscope/database";
import { decideQuietHours, localMinutesInZone, nextWallClockOccurrence, notificationType } from "@tornscope/shared";
import { deliverEvent, type IngestContext, type IngestOutcome, type NotificationDraft } from "./delivery.js";

export type { IngestContext, IngestOutcome, NotificationDraft } from "./delivery.js";

/**
 * Canonical notification INGEST (AUD-37, 2.17.0): extracted mechanically
 * from engine.ts - zero behaviour change. Producers/goals import ingest
 * from here; engine.ts imports and re-exports it for compatibility.
 * This module depends only on delivery.ts (one-way) - never engine.ts.
 */

/** Source events older than this are never notified, even if newly seen. */
export const SOURCE_MAX_AGE_SECONDS = 6 * 3600;

/**
 * THE canonical ingest path. Everything a user ever receives (or silently
 * doesn't) flows through here, so reasons and dedupe behave identically for
 * every producer.
 */
export async function ingest(userId: string, draft: NotificationDraft, ctx: IngestContext): Promise<IngestOutcome> {
  const db = getPrismaClient();
  const meta = notificationType(draft.type);
  if (!meta) return "dropped_disabled";

  // 1. User toggle (explicit choice — nothing recorded: the user decided).
  if (!draft.explicit && ctx.toggles[meta.id] !== true) return "dropped_disabled";

  // 2. Activation boundary: no notification for facts observed before push
  //    was enabled (or long-stale source events).
  const nowSec = Math.floor(Date.now() / 1000);
  if (draft.occurredAt < ctx.enabledAtSec - 60) return "dropped_stale";
  if (!draft.explicit && nowSec - draft.occurredAt > SOURCE_MAX_AGE_SECONDS) return "dropped_stale";

  // 3. Capability gate — recorded (rare, explainable), never silent.
  if (!draft.explicit && meta.requires && ctx.capabilities?.[meta.requires as keyof typeof ctx.capabilities] === false) {
    await db.notificationEvent.create({
      data: {
        userId, type: meta.id, dedupeKey: draft.dedupeKey, occurredAt: new Date(draft.occurredAt * 1000),
        title: draft.title, body: draft.body, clickPath: draft.clickPath ?? meta.clickPath,
        provenance: draft.provenance ?? meta.provenance, status: "suppressed", reason: "missing_capability",
      },
    }).catch(() => undefined);
    return "dropped_capability";
  }

  // 3b. HONEST DEADLINE (2.10.2 regression fix, B3/F2): when a producer
  //     supplies a hard usefulness deadline, an already-elapsed deadline is
  //     NEVER turned into a late push. It is still recorded (status `expired`,
  //     with a machine-readable reason) so the ledger stays explainable.
  //     This also covers a worker restart / scheduler delay that evaluates a
  //     persisted deadline after its window closed.
  const hardDeadlineSec = draft.expiresAtSec;
  const deadlineElapsed = hardDeadlineSec !== undefined && nowSec >= hardDeadlineSec;

  // 4. Profile-level dedupe: one logical event, ever, regardless of devices,
  //    ticks or restarts. The unique constraint is the source of truth.
  //    `expiresAt` is persisted EVEN for a non-deferred event: the retry path
  //    derives its usefulness window from this column, so a travel heads-up
  //    whose first delivery failed can never be retried as a late lie.
  let event;
  try {
    const detectedAt = new Date((draft.detectedAtSec ?? nowSec) * 1000);
    event = await db.notificationEvent.create({
      data: {
        userId, type: meta.id, dedupeKey: draft.dedupeKey, occurredAt: new Date(draft.occurredAt * 1000),
        title: draft.title, body: draft.explicit ? draft.body : (ctx.sensitiveDetails && draft.sensitiveBody ? draft.sensitiveBody : draft.body),
        clickPath: draft.clickPath ?? meta.clickPath, provenance: draft.provenance ?? meta.provenance,
        detectedAt,
        evaluatedAt: new Date(nowSec * 1000),
        scheduledAt: draft.scheduledAtSec !== undefined ? new Date(draft.scheduledAtSec * 1000) : null,
        eventSource: draft.eventSource ?? null,
        expiresAt: hardDeadlineSec !== undefined ? new Date(hardDeadlineSec * 1000) : null,
        status: deadlineElapsed ? "expired" : "pending",
        reason: deadlineElapsed ? "expired" : null,
        expiresAtReason: deadlineElapsed ? "travel deadline elapsed before evaluation" : null,
      },
    });
  } catch (err) {
    // 2.13.3: ONLY the (userId, dedupeKey) unique violation is a duplicate.
    // The previous catch-all masked real DB failures (outages, schema
    // drift) as "duplicate", which callers then treated as "already
    // announced" — silently swallowing facts. Non-P2002 errors propagate
    // so the tick fails loudly and retries next tick.
    if ((err as { code?: unknown }).code === "P2002") return "duplicate";
    throw err;
  }
  if (deadlineElapsed) return "created";

  // 5. Quiet hours: deliver / DEFER (with expiry) / suppress — never silently
  //    drop. Explicit user actions (test) are never deferred.
  //    Deferral expiry is the EARLIEST of the registry's bounded defer window
  //    and the producer's hard usefulness deadline — quiet hours can never
  //    extend a deadline warning past the instant it stops being true.
  const nowLocal = localMinutesInZone(nowSec, ctx.timezone);
  const quietEndSec = ctx.quiet.endMin !== null ? nextWallClockOccurrence(ctx.quiet.endMin, ctx.timezone, nowSec) : null;
  const decision = decideQuietHours(meta, ctx.quiet, nowLocal, { quietEndSec, explicit: draft.explicit });
  if (decision.action === "defer") {
    const deferExpirySec = Math.min(
      draft.occurredAt + meta.maxDeferralAgeSeconds,
      hardDeadlineSec ?? Number.POSITIVE_INFINITY
    );
    await db.notificationEvent.update({
      where: { id: event.id },
      data: {
        status: "deferred",
        deliverAt: new Date(decision.deliverAtSec * 1000),
        expiresAt: new Date(deferExpirySec * 1000),
        expiresAtReason: hardDeadlineSec !== undefined ? "travel deadline usefulness window" : null,
      },
    });
    return "created";
  }
  if (decision.action === "suppress") {
    await db.notificationEvent.update({ where: { id: event.id }, data: { status: "suppressed", reason: decision.reason } });
    return "created";
  }

  await deliverEvent(userId, event.id, { ...draft, title: event.title, body: event.body, clickPath: event.clickPath });
  return "created";
}
