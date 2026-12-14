import { beforeEach, describe, expect, it } from "vitest";
import {
  classifyAlertCommitError,
  commitAlert,
  getAlertCommitFailureCountForTests,
  resetAlertEngineStateForTests,
} from "../src/alerts/engine.js";

/**
 * Fault injection for the alerts commit path (AUD-30/B4).
 *
 * The old bare `catch {}` assumed every failure was the (userId, dedupeKey)
 * unique violation. A P2002 (concurrent tick already committed the same
 * logical alert) is legitimately silent; EVERY other DB error (outage,
 * schema drift, constraint surprises) must be logged, counted and
 * propagated — never swallowed as a "duplicate".
 */

const rule = {
  id: "rule-1",
  userId: "user-1",
  triggerType: "networth_drop",
  config: {},
  quietHours: null,
  cooldownMinutes: 0,
  lastFiredAt: null,
  lastState: {},
  snoozedUntil: null,
};

const draft = {
  triggerType: "networth_drop",
  dedupeKey: "networth_drop:u1:123",
  occurredAt: 1_700_000_000,
  title: "Net worth dropped",
  message: "Your net worth dropped.",
  payload: undefined,
  provenance: undefined,
};

const opts = { quietNow: false, qh: null, channelIds: ["chan-1"], nowSec: 1_700_000_000 };

function fakeDb(over: {
  deliveryError?: unknown;
  channelError?: unknown;
}) {
  const tx = {
    alertDelivery: {
      create: async () => {
        if (over.deliveryError) throw over.deliveryError;
        return { id: "delivery-1" };
      },
    },
    alertChannelDelivery: {
      create: async () => {
        if (over.channelError) throw over.channelError;
        return { id: "channel-delivery-1" };
      },
    },
    alertRule: {
      update: async () => ({}),
    },
  };
  return {
    $transaction: async (fn: (txArg: typeof tx) => Promise<unknown>) => fn(tx),
  } as never;
}

const p2002 = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

beforeEach(() => {
  resetAlertEngineStateForTests();
});

describe("alert commit error classification (AUD-30)", () => {
  it("classifyAlertCommitError: P2002 is duplicate, everything else is failure", () => {
    expect(classifyAlertCommitError(p2002)).toBe("duplicate");
    expect(classifyAlertCommitError(new Error("connection terminated"))).toBe("failure");
    expect(classifyAlertCommitError(Object.assign(new Error("fk"), { code: "P2003" }))).toBe("failure");
    expect(classifyAlertCommitError(null)).toBe("failure");
    expect(classifyAlertCommitError(undefined)).toBe("failure");
  });

  it("P2002 on the delivery insert is silent (concurrent tick won) and NOT counted", async () => {
    await expect(commitAlert(fakeDb({ deliveryError: p2002 }), rule, draft, opts)).resolves.toBeUndefined();
    expect(getAlertCommitFailureCountForTests()).toBe(0);
  });

  it("a non-P2002 DB error is logged, counted and propagated", async () => {
    const boom = new Error("database connection terminated unexpectedly");
    await expect(commitAlert(fakeDb({ deliveryError: boom }), rule, draft, opts)).rejects.toBe(boom);
    expect(getAlertCommitFailureCountForTests()).toBe(1);
  });

  it("P2002 on a channel fan-out row stays idempotent-silent", async () => {
    await expect(commitAlert(fakeDb({ channelError: p2002 }), rule, draft, opts)).resolves.toBeUndefined();
    expect(getAlertCommitFailureCountForTests()).toBe(0);
  });

  it("a non-P2002 fan-out error is counted and propagated", async () => {
    const boom = new Error("deadlock detected");
    await expect(commitAlert(fakeDb({ channelError: boom }), rule, draft, opts)).rejects.toBe(boom);
    expect(getAlertCommitFailureCountForTests()).toBe(1);
  });
});
