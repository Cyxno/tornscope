import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import webpush from "web-push";
import { getPrismaClient, EncryptionService, encryptionFromEnv } from "@tornscope/database";
import {
  checkPushEndpoint,
  classifyPushSendOutcome,
  notificationType,
  providerRejectionReason,
  pushDeliveryOptions,
  pushOptionsForExpiry,
  type PushDeliveryOptions,
  type QuietHoursSettings,
  type ResolvedTypeConfig,
} from "@tornscope/shared";
import { logger } from "../env.js";

/**
 * Notification DELIVERY (AUD-37, 2.17.0): push sending (with the
 * worker-side DNS recheck), per-device delivery fan-out, deferred
 * flush and bounded retries. Extracted mechanically from engine.ts -
 * zero behaviour change. This module is the LEAF of the notifications
 * import graph: the shared draft/context shapes live here so that
 * ingest.ts can depend on delivery one-way (ingest -> delivery) and
 * neither imports engine.ts. engine.ts re-exports these symbols for
 * compatibility with existing imports/tests.
 */

/** Bounded retry backoff (minutes) for transient push failures. */
export const RETRY_BACKOFF_MINUTES = [5, 25, 125];
export const MAX_EVENTS_PER_TICK = 20;

let webpushReady = false;
let encryption: EncryptionService | null = null;

export function pushReady(): boolean {
  return process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY ? true : false;
}

/** VAPID subject fallback mirroring the API's env.ts rule: the public https
 *  origin when known. Apple's push service rejects reserved-TLD mailto:
 *  subjects with 403 BadJwtToken (1.0.3 production finding), so the inert
 *  mailto default is only for dev setups with no public origin. */
function vapidSubject(): string {
  const explicit = (process.env.VAPID_SUBJECT ?? "").trim();
  if (explicit) return explicit;
  const publicOrigin = (process.env.PUBLIC_BASE_URL ?? "").trim();
  return /^https:\/\/\S+$/i.test(publicOrigin) ? publicOrigin : "mailto:alerts@tornscope.local";
}

function webpushClient(): typeof webpush {
  if (!webpushReady) {
    webpush.setVapidDetails(vapidSubject(), process.env.VAPID_PUBLIC_KEY ?? "", process.env.VAPID_PRIVATE_KEY ?? "");
    webpushReady = true;
  }
  return webpush;
}

export function decryptor(): EncryptionService {
  if (!encryption) encryption = encryptionFromEnv();
  return encryption;
}

/** A notification draft produced by ANY producer. Privacy-safe bodies only. */
export interface NotificationDraft {
  type: string;
  /** Deterministic profile-level identity of the logical event. */
  dedupeKey: string;
  /** When the underlying fact happened (epoch sec) — never "now" for facts. */
  occurredAt: number;
  title: string;
  body: string;
  sensitiveBody?: string | null;
  clickPath?: string;
  provenance?: "exact" | "derived" | "estimated" | "inferred";
  /** Explicit user action (test push): bypasses quiet hours deferral. */
  explicit?: boolean;
  /** 2.10.2 lifecycle: when the fact was DETECTED (epoch sec). */
  detectedAtSec?: number;
  /** 2.10.2 lifecycle: DESIRED delivery instant (epoch sec). */
  scheduledAtSec?: number;
  /**
   * 2.10.2: HARD usefulness deadline (epoch sec) for time-critical facts.
   * When set, the event is persisted with this `expiresAt` even when it was
   * NOT deferred, and quiet-hours deferral / bounded retries can never deliver
   * it afterwards. A travel heads-up is only honest before its actual landing;
   * without this override the registry's 1h deferral window (and the wire
   * TTL) would let a "Landing in 2 minutes" push arrive ~58 min AFTER landing.
   * This value comes from the persisted deadline schedule, never from "now".
   */
  expiresAtSec?: number;
  /** 2.10.2: provenance of the source system, machine-readable. */
  eventSource?: string;
}

export interface IngestContext {
  userId: string;
  timezone: string;
  toggles: Record<string, boolean>;
  sensitiveDetails: boolean;
  quiet: QuietHoursSettings;
  enabledAtSec: number;
  capabilities: Record<string, boolean> | null;
  config: ResolvedTypeConfig;
}

export type IngestOutcome = "created" | "duplicate" | "dropped_disabled" | "dropped_capability" | "dropped_stale";

/**
 * Deliver one logical event to every active subscription. Per-device ledger
 * rows record the real outcome; transient failures get bounded retries.
 */
export async function deliverEvent(
  userId: string,
  eventId: string,
  draft: NotificationDraft
): Promise<{ sent: number; revoked: number; failed: number }> {
  const db = getPrismaClient();
  const subs = await db.pushSubscription.findMany({
    where: { userId, revokedAt: null },
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  });
  return deliverToSubscriptions(userId, eventId, draft, subs);
}

/** Delivery fan-out shared by first delivery, deferral flush and retries. */
async function deliverToSubscriptions(
  userId: string,
  eventId: string,
  draft: NotificationDraft,
  subs: Array<{ id: string; endpoint: string; p256dh: string; auth: string }>
): Promise<{ sent: number; revoked: number; failed: number }> {
  const db = getPrismaClient();
  const meta = notificationType(draft.type);
  const payload = JSON.stringify({
    title: draft.title,
    body: draft.body,
    url: draft.clickPath ?? meta?.clickPath ?? "/today",
    tag: `${draft.type}:${draft.dedupeKey}`,
    icon: "/icons/tornscope-notifications-192.png",
    badge: "/icons/tornscope-badge-monochrome.png",
    // 2.13.3: hard usefulness deadline (epoch sec) when the producer set
    // one — the service worker drops pushes that arrive past it instead
    // of presenting a stale "Landing in 2 minutes" as fresh.
    ...(draft.expiresAtSec !== undefined ? { expiresAt: draft.expiresAtSec } : {}),
  });

  const dispatchedAt = new Date();
  let sent = 0;
  let revoked = 0;
  let failed = 0;
  let providerAcceptedAt: Date | null = null;
  for (const sub of subs) {
    // Per-device dedupe: the unique constraint makes retries idempotent.
    let deliveryId: string;
    try {
      const row = await db.notificationDelivery.create({
        data: {
          userId,
          subscriptionId: sub.id,
          eventKey: draft.dedupeKey,
          notificationType: draft.type,
          eventId,
          status: "pending",
          attempts: 0,
        },
        select: { id: true },
      });
      deliveryId = row.id;
    } catch {
      continue; // already delivered/attempted for this device
    }
    // 2.13.3: clamp the provider TTL to the fact's remaining usefulness
    // window so a reconnecting device can never receive it as fresh
    // after it stopped being true.
    const outcome = await sendToSubscriptionRow(sub, payload, pushOptionsForExpiry(draft.type, draft.expiresAtSec, Math.floor(Date.now() / 1000)));
    if (outcome === "sent") {
      const acceptedAt = new Date();
      providerAcceptedAt ??= acceptedAt;
      await db.notificationDelivery.update({
        where: { id: deliveryId },
        data: { status: "sent", sentAt: acceptedAt, providerAcceptedAt: acceptedAt },
      });
      sent += 1;
    } else if (outcome === "gone") {
      await db.notificationDelivery.update({
        where: { id: deliveryId },
        data: { status: "invalid_subscription", reason: "invalid_subscription" },
      });
      await db.pushSubscription.update({ where: { id: sub.id }, data: { revokedAt: new Date() } }).catch(() => undefined);
      revoked += 1;
    } else {
      await db.notificationDelivery.update({
        where: { id: deliveryId },
        data: { status: "failed", attempts: 1, nextAttemptAt: new Date(Date.now() + RETRY_BACKOFF_MINUTES[0]! * 60_000) },
      });
      failed += 1;
    }
  }

  await db.notificationEvent.update({
    where: { id: eventId },
    data: {
      status: sent > 0 ? "delivered" : subs.length === 0 ? "suppressed" : "failed",
      reason: subs.length === 0 ? "device_disabled" : null,
      dispatchedAt,
      providerAcceptedAt,
    },
  }).catch(() => undefined);
  return { sent, revoked, failed };
}

/**
 * AUD-54 (F-6): worker-side DNS-recheck before every push send — the analog
 * of the API's `push-ssrf.assertPublicEndpoint` (apps/api). Endpoints are
 * validated at subscribe time, but a stored hostname can be repointed
 * (DNS rebinding) between subscribe and send; resolving immediately before
 * the POST closes the trivial SSRF path. Residual TOCTOU (web-push resolves
 * again itself) is accepted — container egress rules are the complementary
 * control, exactly as documented API-side.
 *
 * Verdicts: "private" (a literal or resolved address is non-public → the
 * caller revokes, never sends) · "unresolvable" (parse/DNS failure →
 * transient error, subscription kept) · "public" (all addresses public).
 * Duplication note: the range table mirrors push-ssrf.ts until the shared
 * plumbing dedupe (AUD-41) consolidates it — keep behavior identical.
 */
export type PushEndpointDnsVerdict = "public" | "private" | "unresolvable";

const PUSH_PRIVATE_RANGES: Array<{ prefix: string; bits: number }> = [
  { prefix: "127.0.0.0", bits: 8 },
  { prefix: "10.0.0.0", bits: 8 },
  { prefix: "172.16.0.0", bits: 12 },
  { prefix: "192.168.0.0", bits: 16 },
  { prefix: "169.254.0.0", bits: 16 },
  { prefix: "0.0.0.0", bits: 8 },
  { prefix: "100.64.0.0", bits: 10 },
  { prefix: "fc00::", bits: 7 },
  { prefix: "fe80::", bits: 10 },
  { prefix: "::1", bits: 128 },
];

function pushIpToBigInt(ip: string): bigint {
  if (ip.includes(":")) {
    const parts = ip.split("::");
    const head = parts[0] ? parts[0].split(":") : [];
    const tail = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - head.length - tail.length;
    const groups = [...head, ...Array(missing).fill("0"), ...tail];
    let result = 0n;
    for (const g of groups) result = (result << 16n) | BigInt(parseInt(g || "0", 16));
    return result;
  }
  const octets = ip.split(".").map(Number);
  return BigInt(octets[0] ?? 0) * 256n ** 3n + BigInt(octets[1] ?? 0) * 256n ** 2n + BigInt(octets[2] ?? 0) * 256n + BigInt(octets[3] ?? 0);
}

function isPrivatePushAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return true;
  if (ip.toLowerCase().startsWith("::ffff:")) return isPrivatePushAddress(ip.slice(7));
  const totalBits = version === 6 ? 128 : 32;
  const addr = pushIpToBigInt(ip);
  for (const range of PUSH_PRIVATE_RANGES) {
    const rangeVersion = range.prefix.includes(":") ? 6 : 4;
    if (rangeVersion !== version) continue;
    const base = pushIpToBigInt(range.prefix);
    const mask = ((1n << BigInt(range.bits)) - 1n) << BigInt(totalBits - range.bits);
    if ((addr & mask) === (base & mask)) return true;
  }
  return false;
}

export async function pushEndpointDnsVerdict(endpoint: string): Promise<PushEndpointDnsVerdict> {
  let hostname: string;
  try {
    // Node keeps the brackets on IPv6-literal hostnames ("[::1]") — strip
    // them or isIP() misses the literal and DNS lookup takes over.
    hostname = new URL(endpoint).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "unresolvable";
  }
  if (isIP(hostname) !== 0) {
    return isPrivatePushAddress(hostname) ? "private" : "public";
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return "unresolvable";
  }
  if (addresses.length === 0) return "unresolvable";
  return addresses.some((a) => isPrivatePushAddress(a.address)) ? "private" : "public";
}

async function sendToSubscriptionRow(
  sub: { id: string; endpoint: string; p256dh: string; auth: string },
  payload: string,
  options: PushDeliveryOptions
): Promise<"sent" | "gone" | "error"> {
  // SSRF guard (defense in depth — endpoints are validated at subscribe
  // time): a stored endpoint pointing at loopback/private space is never
  // legitimate, so revoke it instead of POSTing into the network.
  if (!checkPushEndpoint(sub.endpoint).allowed) return "gone";
  // AUD-54 (F-6): DNS-recheck immediately before send. A hostname that now
  // resolves private is revoked like a syntactically invalid endpoint; a
  // transient DNS failure stays a retryable error and must NOT revoke a
  // healthy subscription.
  const dnsVerdict = await pushEndpointDnsVerdict(sub.endpoint);
  if (dnsVerdict === "private") return "gone";
  if (dnsVerdict === "unresolvable") return "error";
  try {
    const wp = webpushClient();
    // 2.10.1: the registry-driven options are the ONLY place TTL / Urgency /
    // Topic reach the push service. Without them web-push defaults to a
    // 4-week TTL and "normal" urgency, which is what let a stale cooldown
    // arrive hours (or days) after it stopped being useful.
    await wp.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload,
      { TTL: options.ttlSeconds, urgency: options.urgency, topic: options.topic }
    );
    return "sent";
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    // 401/403 are SERVER-CONFIG rejections (bad VAPID subject/keys — 1.0.3:
    // Apple answered 403 BadJwtToken while the subscription was fine), so
    // they must NOT revoke; they retry like transient failures. Only the
    // provider saying the subscription no longer exists (404/410) revokes.
    const outcome = classifyPushSendOutcome(status);
    logger.warn(
      {
        subscriptionId: sub.id,
        endpointHost: safeEndpointHost(sub.endpoint),
        outcome,
        statusCode: status ?? null,
        providerReason: providerRejectionReason((err as { body?: unknown }).body),
      },
      "push delivery failed"
    );
    return outcome === "gone" ? "gone" : "error";
  }
}

/** Host of a push endpoint for logging — never the full endpoint (it
 *  embeds the subscription token). Unparsable endpoints log as null. */
function safeEndpointHost(endpoint: string): string | null {
  try {
    return new URL(endpoint).host;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Ticks: deferral flush + bounded retry                                       */
/* -------------------------------------------------------------------------- */

/**
 * Effective expiry of a logical event (2.10.1).
 *
 * - Deferred events already carry `expiresAt` (= occurredAt + the registry's
 *   maxDeferralAgeSeconds), written by ingest().
 * - Events that were NEVER deferred have no `expiresAt`. Before 2.10.1 their
 *   retries could still be delivered hours later by the 5/25/125-minute
 *   backoff ladder. We derive a bounded fallback from the wire-level policy
 *   TTL so a retry is only attempted while the fact is still useful.
 *
 * WHY `>=` / `>` against `now`: an event expires the INSTANT its usefulness
 * window closes; using a strict `<` left a one-tick race where a just-expired
 * push still went out.
 */
function effectiveExpiresAt(event: { expiresAt: Date | null; occurredAt: Date; type: string }): Date {
  if (event.expiresAt !== null) return event.expiresAt;
  const ttlSec = pushDeliveryOptions(event.type).ttlSeconds;
  return new Date(event.occurredAt.getTime() + ttlSec * 1000);
}

/**
 * Retire an event whose usefulness has expired. The ledger is updated HONESTLY
 * (status `expired`, reason `expired`) and its still-failed device rows are
 * closed too, so nothing silently disappears and no later retry can resurrect
 * it. Never deletes rows — the delivery history stays explainable.
 */
async function expireEvent(db: ReturnType<typeof getPrismaClient>, eventId: string): Promise<void> {
  await db.notificationEvent.update({
    where: { id: eventId },
    data: { status: "expired", reason: "expired", expiresAtReason: "event usefulness window elapsed" },
  }).catch(() => undefined);
  await db.notificationDelivery.updateMany({
    // `expired` is an EVENT-level status (NOTIFICATION_EVENT_STATUSES);
    // device rows use the documented DELIVERY_STATUSES vocabulary, so they
    // become `suppressed` with the machine reason `expired`. No silent drop:
    // the reason is visible in Settings → Recent deliveries.
    where: { eventId, status: { in: ["pending", "failed"] } },
    data: { status: "suppressed", reason: "expired", nextAttemptAt: null },
  }).catch(() => undefined);
}

/** Deliver due deferred events; expire stale ones instead of sending them. */
export async function flushDeferredForUser(userId: string, ctx: IngestContext): Promise<void> {
  const db = getPrismaClient();
  const now = new Date();
  const due = await db.notificationEvent.findMany({
    where: { userId, status: "deferred", deliverAt: { lte: now } },
    orderBy: { occurredAt: "asc" },
    take: MAX_EVENTS_PER_TICK,
  });
  for (const event of due) {
    // 2.10.1: same expiry gate as the retry path — one rule, no drift.
    if (now > effectiveExpiresAt(event)) {
      await expireEvent(db, event.id);
      continue;
    }
    await deliverEvent(userId, event.id, {
      type: event.type,
      dedupeKey: event.dedupeKey,
      occurredAt: Math.floor(event.occurredAt.getTime() / 1000),
      title: event.title,
      body: event.body,
      clickPath: event.clickPath,
      // 2.13.3: carry the persisted hard deadline so TTL/retention bounds
      // still apply on the deferred-flush path.
      expiresAtSec: event.expiresAt !== null ? Math.floor(event.expiresAt.getTime() / 1000) : undefined,
    });
  }
  void ctx;
}

/** Bounded retries for events whose every device attempt failed. */
export async function retryFailedForUser(userId: string): Promise<void> {
  const db = getPrismaClient();
  const now = new Date();
  const events = await db.notificationEvent.findMany({
    where: { userId, status: "failed" },
    orderBy: { occurredAt: "asc" },
    take: MAX_EVENTS_PER_TICK,
  });
  for (const event of events) {
    // 2.10.1 (P3): an overdue retry is WORSE than no delivery for a
    // time-bound trigger ("cooldown was ready 2h ago" is spam). Retire it in
    // the ledger instead of delivering it or leaving it pending forever.
    if (now > effectiveExpiresAt(event)) {
      await expireEvent(db, event.id);
      continue;
    }
    const pending = await db.notificationDelivery.findMany({
      where: { eventId: event.id, status: "failed", nextAttemptAt: { lte: now }, attempts: { lt: RETRY_BACKOFF_MINUTES.length } },
      include: { subscription: true },
    });
    let anySent = false;
    let firstAcceptedAt: Date | null = null;
    const retryDispatchedAt = new Date();
    for (const delivery of pending) {
      if (delivery.subscription.revokedAt !== null) {
        await db.notificationDelivery.update({ where: { id: delivery.id }, data: { status: "invalid_subscription", reason: "device_disabled" } });
        continue;
      }
      const payload = JSON.stringify({
        title: event.title, body: event.body, url: event.clickPath,
        tag: `${event.type}:${event.dedupeKey}`,
        icon: "/icons/tornscope-notifications-192.png",
        badge: "/icons/tornscope-badge-monochrome.png",
        expiresAt: Math.floor(effectiveExpiresAt(event).getTime() / 1000),
      });
      const options = pushOptionsForExpiry(event.type, Math.floor(effectiveExpiresAt(event).getTime() / 1000), Math.floor(Date.now() / 1000));
      const outcome = await sendToSubscriptionRow(delivery.subscription, payload, options);
      if (outcome === "sent") {
        const acceptedAt = new Date();
        firstAcceptedAt ??= acceptedAt;
        // F8 fix (2.10.2): a retry-only success must record provider acceptance
        // on BOTH the device row and the event, exactly like a first-attempt
        // success in deliverToSubscriptions(). Otherwise "every event records
        // provider acceptance" was false for retried deliveries.
        await db.notificationDelivery.update({
          where: { id: delivery.id },
          data: { status: "sent", sentAt: acceptedAt, providerAcceptedAt: acceptedAt, attempts: { increment: 1 }, nextAttemptAt: null },
        });
        anySent = true;
      } else if (outcome === "gone") {
        await db.notificationDelivery.update({ where: { id: delivery.id }, data: { status: "invalid_subscription", reason: "invalid_subscription" } });
        await db.pushSubscription.update({ where: { id: delivery.subscriptionId }, data: { revokedAt: new Date() } }).catch(() => undefined);
      } else {
        const attempts = delivery.attempts + 1;
        const next = RETRY_BACKOFF_MINUTES[attempts];
        // Never schedule a retry past the event's usefulness window: the next
        // tick would otherwise expire it (or, worse, deliver it borderline).
        const nextAt = next ? new Date(Date.now() + next * 60_000) : null;
        const capped = nextAt !== null && nextAt > effectiveExpiresAt(event);
        await db.notificationDelivery.update({
          where: { id: delivery.id },
          data: {
            attempts,
            nextAttemptAt: capped ? null : nextAt,
            lastError: capped ? "expired" : "transient",
            ...(capped ? { status: "suppressed", reason: "expired" } : {}),
          },
        });
      }
    }
    if (anySent) {
      await db.notificationEvent.update({
        where: { id: event.id },
        data: {
          status: "delivered",
          reason: null,
          dispatchedAt: retryDispatchedAt,
          providerAcceptedAt: firstAcceptedAt,
        },
      }).catch(() => undefined);
    }
  }
}
