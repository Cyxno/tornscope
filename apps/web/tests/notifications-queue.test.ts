import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createSerialQueue } from "../src/lib/serialQueue";

/**
 * AUD-33 (G-3): notification-toggle race. The serial queue is unit-tested
 * directly (node env, no DOM harness): tasks run one-at-a-time in enqueue
 * order, a queued task observes the state the previous task applied
 * (the stale-categories bug), and a failure never wedges the chain.
 * Component wiring is pinned by source contract.
 */

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const settings = read("../src/lib/components/NotificationsSettings.svelte");

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("serial queue (AUD-33)", () => {
  it("runs tasks strictly in enqueue order, never concurrently", async () => {
    const queue = createSerialQueue();
    const events: string[] = [];
    const first = queue.run(async () => {
      events.push("first:start");
      await delay(30);
      events.push("first:end");
      return 1;
    });
    const second = queue.run(async () => {
      events.push("second:start");
      events.push("second:end");
      return 2;
    });
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  it("a queued toggle builds its payload from the state the previous toggle applied (G-3 regression)", async () => {
    // Mirrors toggleType: payload = {...currentCategories, [id]: value}
    // built inside the task. Without serialization both quick toggles
    // would snapshot the same stale categories and the second POST would
    // silently drop the first change.
    const queue = createSerialQueue();
    const categories: Record<string, boolean> = { travel: true, drug: true };
    const sent: Array<Record<string, boolean>> = [];
    const toggle = (id: string, value: boolean) =>
      queue.run(async () => {
        const payload = { ...categories, [id]: value };
        await delay(10);
        sent.push(payload);
        Object.assign(categories, payload);
      });
    await Promise.all([toggle("travel", false), toggle("drug", false)]);
    expect(sent[0]).toEqual({ travel: false, drug: true });
    expect(sent[1]).toEqual({ travel: false, drug: false });
    expect(categories).toEqual({ travel: false, drug: false });
  });

  it("a rejected task reaches its caller and does not wedge the queue", async () => {
    const queue = createSerialQueue();
    await expect(
      queue.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(queue.run(async () => 42)).resolves.toBe(42);
    await delay(0);
    expect(queue.pending).toBe(0);
  });
});

describe("NotificationsSettings wiring (source contract)", () => {
  it("all preference mutators go through the serialized queue", () => {
    expect(settings).toContain("createSerialQueue()");
    expect(settings).toContain("queuePrefsUpdate");
    for (const fn of ["toggleType", "setConfig", "toggleSensitive", "setQuietHours", "setBypassCritical"]) {
      const start = settings.indexOf(`async function ${fn}`);
      expect(start, fn).toBeGreaterThan(-1);
      const body = settings.slice(start, settings.indexOf("\n  }", start));
      expect(body, fn).toContain("queuePrefsUpdate");
    }
  });

  it("toggleType no longer snapshots categories before the await (stale-payload regression)", () => {
    expect(settings).not.toContain("const categories = { ...status.preferences.categories");
    expect(settings).toContain("categories: { ...status!.preferences.categories, [id]: value }");
  });

  it("responses apply behind a monotonic seq guard", () => {
    expect(settings).toContain("prefsMutationSeq");
    expect(settings).toContain("seq > appliedPrefsSeq");
  });

  it("alert threshold edits are serialized on the same queue", () => {
    const start = settings.indexOf("async function setAlertThreshold");
    expect(settings.slice(start, start + 900)).toContain("prefsQueue.run");
  });
});
