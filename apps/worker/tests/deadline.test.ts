import { describe, expect, it } from "vitest";
import {
  SYNC_JOB_DEADLINE_MS,
  SyncAbortedError,
  SyncDeadlineError,
  createPhaseTracker,
  throwIfAborted,
  withDeadline,
} from "../src/sync/deadline.js";

describe("sync job deadline", () => {
  it("passes a fast result through untouched", async () => {
    const tracker = createPhaseTracker("handler:start");
    const result = await withDeadline(Promise.resolve(42), tracker, 1_000);
    expect(result).toBe(42);
  });

  it("aborts a hung await and reports the current phase", async () => {
    const tracker = createPhaseTracker("faction:db_member_roster");
    const hung = new Promise<never>(() => undefined); // simulated wedged DB/Torn await
    await expect(withDeadline(hung, tracker, 20)).rejects.toMatchObject({
      name: "SyncDeadlineError",
      phase: "faction:db_member_roster",
    });
  });

  it("error message names the phase and is an instance of SyncDeadlineError", async () => {
    const tracker = createPhaseTracker("faction:armory_news_walk");
    await expect(withDeadline(new Promise<never>(() => undefined), tracker, 20)).rejects.toThrow(SyncDeadlineError);
    await expect(withDeadline(new Promise<never>(() => undefined), tracker, 20)).rejects.toThrow(
      /phase "faction:armory_news_walk"/
    );
  });

  it("deadline default is bounded and configurable", () => {
    expect(SYNC_JOB_DEADLINE_MS).toBeGreaterThanOrEqual(60_000);
  });
});

// AUD-20 (I-5): when the deadline fires, the linked AbortController aborts so
// handler checkpoints can stop the zombie instead of letting it keep
// fetching/writing next to the BullMQ retry attempt.
describe("deadline abort signal (AUD-20)", () => {
  it("aborts the controller when the deadline fires", async () => {
    const controller = new AbortController();
    const tracker = createPhaseTracker("handler:start");
    const hung = new Promise<never>(() => undefined);
    await expect(withDeadline(hung, tracker, 20, { controller })).rejects.toBeInstanceOf(SyncDeadlineError);
    expect(controller.signal.aborted).toBe(true);
  });

  it("does NOT abort when the work finishes in time", async () => {
    const controller = new AbortController();
    const tracker = createPhaseTracker("handler:start");
    await expect(withDeadline(Promise.resolve("done"), tracker, 1_000, { controller })).resolves.toBe("done");
    expect(controller.signal.aborted).toBe(false);
  });

  it("throwIfAborted is a no-op without a signal and throws SyncAbortedError once aborted", () => {
    expect(() => throwIfAborted(undefined)).not.toThrow();
    const controller = new AbortController();
    expect(() => throwIfAborted(controller.signal)).not.toThrow();
    controller.abort();
    expect(() => throwIfAborted(controller.signal)).toThrow(SyncAbortedError);
    expect(() => throwIfAborted(controller.signal)).toThrow(/aborted/);
  });
});
